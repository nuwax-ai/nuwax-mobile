import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRepoPageBySlug } from "@/servers/repo";
import { ImMsgRow } from "@/pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";
import { chatTimelineImports } from "./chatTimelineHarness";
import {
  formatImRepoDocExcerpt,
  applyImRepoDocPreview,
  loadImRepoDocPreview,
  parseImRepoDocLinks,
} from "@/utils/im/imRepoDocPreview";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/servers/useRequest", () => ({ default: request }));

const origin = "https://chat.example";
const link = "/repo/doc/team_2026";
const pageId = "1931463741537304579";

function metadata(access: unknown, extra = {}) {
  return {
    code: "0000",
    data: { id: pageId, title: "项目交接", pageType: "doc", myAccess: access, ...extra },
  };
}

beforeEach(() => {
  request.mockReset();
});

describe("聊天资料库链接识别", () => {
  it("识别本站旧消息中的绝对和相对链接，保留参数、锚点和顺序", () => {
    const first = origin + link + "?tab=archive#a1";
    const second = link + "#a2";
    const items = parseImRepoDocLinks(`  ${first}\n${second}\t${first}  `, origin);
    expect(items.map((item) => [item.slug, item.raw])).toEqual([
      ["team_2026", first],
      ["team_2026", second],
    ]);
    expect(parseImRepoDocLinks(link, "")[0]?.raw).toBe(link);
  });

  it.each([
    `点击查看 ${link}`,
    `[文档](${link})`,
    `${link}\nhttps://other.example/`,
    `${link}/nested`,
    `${link}。`,
    "https://chat.example.evil/repo/doc/team_2026",
    "http://chat.example/repo/doc/team_2026",
    "https://chat.example@other.example/repo/doc/team_2026",
    "//other.example/repo/doc/team_2026",
    "/repo/share/team_2026",
  ])("让正文及其它地址保留原有渲染 %s", (input) => {
    expect(parseImRepoDocLinks(input, origin)).toEqual([]);
  });

  it("超过现有 PC 口径的五条链接时保留整条消息", () => {
    const links = Array.from({ length: 6 }, (_, i) => `/repo/doc/test-${i}`);
    expect(parseImRepoDocLinks(links.slice(0, 5).join(" "), origin)).toHaveLength(5);
    expect(parseImRepoDocLinks(links.join(" "), origin)).toEqual([]);
  });
});

it("待校验时先使用资料卡占位，成功或失败后按结果更新", () => {
  const pending = parseImRepoDocLinks(link, origin)[0];
  expect(pending).toMatchObject({ resolving: true, title: "", excerpt: "", inaccessible: false });
  applyImRepoDocPreview(pending, {
    title: "已授权文档", iconFileName: "doc.docx", excerpt: "摘要", owner: "作者",
    permissionKey: "Mobile.ImDocCard.view", inaccessible: false,
  });
  expect(pending).toMatchObject({ resolving: false, title: "已授权文档", excerpt: "摘要" });

  const failed = parseImRepoDocLinks(link, origin)[0];
  applyImRepoDocPreview(failed, null);
  expect(failed).toMatchObject({ resolving: false, raw: link, title: "", excerpt: "" });
});

it("打开已缓存会话时只提前检查末屏最近一个文档，过期的行不接收回包", async () => {
  let finish!: (preview: unknown) => void;
  const load = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, parseImRepoDocLinks, applyImRepoDocPreview,
    resolveRepoRequestOrigin: () => origin, loadImRepoDocPreview: load,
    createListDiagnosticPerformance: () => ({}),
  }, "APP-HARMONY");
  const timeline = new Timeline({
    session: { isChatCurrent: () => true, pageSessionStamp: "user-a" },
    gestures: { pullEntryDialog: false },
  });
  const earlier = Object.assign(new ImMsgRow(), { msgId: "earlier", bodyText: link });
  const latest = Object.assign(new ImMsgRow(), { msgId: "latest", bodyText: "/repo/doc/second" });
  timeline.messages.value = [earlier, latest];
  timeline.prepareCachedEntryRepoDoc();
  expect(load).toHaveBeenCalledExactlyOnceWith("second", "user-a", expect.any(Function));
  expect(latest.repoDocPending).toBe(false);
  expect(latest.repoDocLinks[0]).toMatchObject({ resolving: true, title: "" });
  expect(earlier.repoDocLinks).toEqual([]);

  timeline.messages.value = [earlier];
  finish({ title: "旧文档", excerpt: "", owner: "", iconFileName: "", permissionKey: "", inaccessible: false });
  await Promise.resolve();
  expect(latest.repoDocLinks[0].title).toBe("");
  expect(timeline.repoDocTick.value).toBe(0);
});

it("缓存文档预览回包应用后递增卡片版本号，驱动 Android 重建卡片", async () => {
  let finish!: (preview: unknown) => void;
  const load = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
    ...chatTimelineImports, parseImRepoDocLinks, applyImRepoDocPreview,
    resolveRepoRequestOrigin: () => origin, loadImRepoDocPreview: load,
    createListDiagnosticPerformance: () => ({}),
  }, "APP-ANDROID");
  const timeline = new Timeline({
    session: { isChatCurrent: () => true, pageSessionStamp: "user-a" },
    gestures: { pullEntryDialog: false },
  });
  const latest = Object.assign(new ImMsgRow(), { msgId: "latest", bodyText: "/repo/doc/second" });
  timeline.messages.value = [latest];
  timeline.prepareCachedEntryRepoDoc();
  const card = { title: "已授权文档", excerpt: "摘要", owner: "作者", iconFileName: "doc.docx", permissionKey: "Mobile.ImDocCard.view", inaccessible: false };
  const cached = (load.mock.calls[0] as unknown as [string, string, (card: unknown) => void])[2];
  cached(card);
  expect(timeline.repoDocTick.value).toBe(1);
  finish({ ...card });
  await Promise.resolve();
  expect(latest.repoDocLinks[0]).toMatchObject({ resolving: false, title: "已授权文档", excerpt: "摘要" });
  expect(timeline.repoDocTick.value).toBe(1);
});

describe("聊天资料库卡片权限", () => {
  const readable = () => metadata({ viewable: true });
  const excerpt = (markdown: string) => ({ code: "0000", data: { markdown } });

  it("缓存期内校验文档权限，编辑时间未变时不重复下载正文，编辑后刷新", async () => {
    const stamp = "same-revision";
    const detail = (editedAt: string) => metadata({ viewable: true }, { editedAt });
    request.mockResolvedValueOnce(detail("2026-12-29 12:00:00")).mockResolvedValueOnce(excerpt("原文档"));
    await loadImRepoDocPreview("team_2026", stamp);
    request.mockResolvedValueOnce(detail("2026-12-29 12:00:00"));
    expect((await loadImRepoDocPreview("team_2026", stamp))?.excerpt).toBe("原文档");
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[2][0].url).toBe("/api/repo/s/team_2026");
    request.mockResolvedValueOnce(detail("2026-12-29 12:01:00")).mockResolvedValueOnce(excerpt("修改后的文档"));
    expect((await loadImRepoDocPreview("team_2026", stamp))?.excerpt).toBe("修改后的文档");
    expect(request).toHaveBeenCalledTimes(5);
  });

  it.each(["撤权", "未知", "失败", "不变"])("重进首帧直接复用同一会话的卡片，后台校验结果为%s", async kind => {
    const stamp = "direct-" + kind;
    const detail = metadata({ viewable: true, editable: true }, { creatorName: "作者", editedAt: "2026-12-29 10:00:00" });
    request.mockResolvedValueOnce(detail).mockResolvedValueOnce(excerpt("这里是一段足够长的资料文档摘要"));
    await loadImRepoDocPreview("team_2026", stamp);
    const Timeline = loadUtsClass("pages/message/components/chat-view-runtime/chat-timeline.uts", "ChatTimeline", {
      ...chatTimelineImports, parseImRepoDocLinks, applyImRepoDocPreview, loadImRepoDocPreview,
      resolveRepoRequestOrigin: () => origin, createListDiagnosticPerformance: () => ({}),
    }, "APP-IOS");
    const timeline = new Timeline({
      session: { isChatCurrent: () => true, pageSessionStamp: stamp },
      gestures: { pullEntryDialog: false },
    });
    const row = Object.assign(new ImMsgRow(), { msgId: "latest", bodyText: link });
    timeline.messages.value = [row];
    if (kind == "失败") request.mockRejectedValueOnce(new Error("offline"));
    else request.mockResolvedValueOnce(kind == "不变" ? detail : metadata(kind == "未知" ? {} : { viewable: false }));
    timeline.prepareCachedEntryRepoDoc();
    const card = row.repoDocLinks[0];
    expect(card).toMatchObject({ title: "项目交接", owner: "作者", excerpt: "这里是一段足够长的资料文档摘要", resolving: false });
    expect(request).toHaveBeenCalledTimes(3);
    await loadImRepoDocPreview("team_2026", stamp);
    if (kind == "不变") {
      expect(timeline.repoDocTick.value).toBe(0);
      expect(card.title).toBe("项目交接");
    } else {
      expect(card).toMatchObject({ title: "", owner: "", excerpt: "", permissionKey: "", inaccessible: kind == "撤权" });
      expect(timeline.repoDocTick.value).toBe(1);
      expect(parseImRepoDocLinks(link, origin, stamp, true)[0].title).toBe("");
    }
  });

  it("重复引用同一文档和快速重进共享校验，短链改指后所有行立即撤掉旧内容", async () => {
    const stamp = "shared";
    request.mockResolvedValueOnce(readable()).mockResolvedValueOnce(excerpt("旧摘要"));
    await loadImRepoDocPreview("team_2026", stamp);
    const first = parseImRepoDocLinks(link, origin, stamp, true)[0];
    const second = parseImRepoDocLinks(link + "#a", origin, stamp, true)[0];
    expect(first).toMatchObject({ compactPlaceholder: true, resolving: false, excerpt: "旧摘要" });
    expect(second.excerpt).toBe("旧摘要");
    let finish!: (value: unknown) => void;
    request.mockResolvedValueOnce(metadata({ viewable: true }, { id: "777", title: "新文档" }))
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const pending = loadImRepoDocPreview(first.slug, stamp, card => applyImRepoDocPreview(first, card));
    expect(loadImRepoDocPreview(second.slug, stamp, card => applyImRepoDocPreview(second, card))).toBe(pending);
    await vi.waitFor(() => expect(second.title).toBe("新文档"));
    expect([first.excerpt, second.excerpt]).toEqual(["", ""]);
    const reentered = parseImRepoDocLinks(link, origin, stamp, true)[0];
    expect(loadImRepoDocPreview(reentered.slug, stamp, card => applyImRepoDocPreview(reentered, card))).toBe(pending);
    expect(reentered).toMatchObject({ title: "新文档", excerpt: "", resolving: false });
    finish(excerpt("新摘要"));
    expect((await pending)?.excerpt).toBe("新摘要");
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("未启用快照的读取只使用短摘要占位，校验后静默更新", async () => {
    const stamp = "quiet-refresh";
    request.mockResolvedValueOnce(readable()).mockResolvedValueOnce(excerpt("Sheet 1"));
    await loadImRepoDocPreview("team_2026", stamp);
    const item = parseImRepoDocLinks(link, origin, stamp)[0];
    expect(item).toMatchObject({ compactPlaceholder: true, resolving: true, title: "", excerpt: "" });
    let finish!: (value: unknown) => void;
    request.mockResolvedValueOnce(metadata({ viewable: true, editable: true }, { title: "新标题" }))
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const cached = vi.fn(value => applyImRepoDocPreview(item, value));
    const updated = loadImRepoDocPreview(item.slug, stamp, cached);
    expect(cached).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(item).toMatchObject({ title: "新标题", excerpt: "Sheet 1", permissionKey: "Mobile.ImDocCard.edit", resolving: false }));
    finish(excerpt("Sheet 2"));
    expect(applyImRepoDocPreview(item, await updated)).toBe(true);
    expect(item.excerpt).toBe("Sheet 2");
    expect(cached).toHaveBeenCalledOnce();
  });

  it.each(["拒绝", "未知", "换号", "短链改指", "过期"])("%s时不复用历史摘要", async kind => {
    const stamp = "isolate-" + kind;
    request.mockResolvedValueOnce(readable()).mockResolvedValueOnce(excerpt("原摘要"));
    await loadImRepoDocPreview("team_2026", stamp);
    const cached = vi.fn();
    if (kind == "过期") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300001);
    try {
      if (kind == "换号" || kind == "过期") {
        const other = parseImRepoDocLinks(link, origin, kind == "换号" ? "another" : stamp, true)[0];
        expect(other).toMatchObject({ title: "", excerpt: "", resolving: true });
      }
      const access = kind == "拒绝" ? { viewable: false } : kind == "未知" ? {} : { viewable: true };
      request.mockResolvedValueOnce(metadata(access, kind == "短链改指" ? { id: "4567" } : {}));
      if (access.viewable) request.mockResolvedValueOnce(excerpt("新摘要"));
      const result = await loadImRepoDocPreview("team_2026", kind == "换号" ? "another" : stamp, cached);
      if (kind == "短链改指") {
        expect(cached).toHaveBeenCalledOnce();
        expect(cached.mock.calls[0][0].excerpt).not.toBe("原摘要");
      } else {
        expect(cached).not.toHaveBeenCalled();
      }
      expect(result?.excerpt).not.toBe("原摘要");
      expect(parseImRepoDocLinks(link, origin, stamp)[0].excerpt).toBe("");
      if (!access.viewable) expect(parseImRepoDocLinks(link, origin, stamp)[0].compactPlaceholder).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("按查看权限走已有只读摘要接口，保留长 ID，后台请求不触发登录或提示", async () => {
    request.mockResolvedValueOnce(metadata({ viewable: true, exportable: false, editable: true }, { creatorName: "冯飞" }));
    request.mockResolvedValueOnce({
      code: "0000",
      data: { markdown: "# 项目交接\n- 本周先处理**回归**，详见[流程](https://review.example)。" },
    });
    const preview = await loadImRepoDocPreview("team_2026", "session-a");
    expect(preview).toMatchObject({ title: "项目交接", excerpt: "本周先处理回归，详见流程。", iconFileName: "doc.docx", owner: "冯飞", permissionKey: "Mobile.ImDocCard.edit" });
    expect(request.mock.calls.map(([options]) => options)).toEqual([
      expect.objectContaining({
        url: "/api/repo/s/team_2026", method: "GET", suppressAuthRedirect: true, suppressErrorToast: true,
      }),
      expect.objectContaining({
        url: `/api/repo/pages/${pageId}/preview/markdown`, method: "GET", suppressAuthRedirect: true, suppressErrorToast: true,
      }),
    ]);
  });

  it.each([null, {}, { viewable: 1 }])(
    "权限未知时保留原链接 %j",
    async (access) => {
      request.mockResolvedValueOnce(metadata(access));
      expect(await loadImRepoDocPreview("team_2026", "session-a")).toBeNull();
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("明确无权限时保留卡片但不暴露返回的标题、所有者或摘要", async () => {
    request.mockResolvedValueOnce(metadata({ viewable: false }, { creatorName: "敏感姓名" }));
    expect(await loadImRepoDocPreview("team_2026", "session-a")).toMatchObject({
      inaccessible: true, title: "", owner: "", excerpt: "", permissionKey: "",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ viewable: true, manageable: true, editable: true }, "Mobile.ImDocCard.manage"],
    [{ viewable: true, commentable: true }, "Mobile.ImDocCard.comment"],
    [{ viewable: true }, "Mobile.ImDocCard.view"],
  ])("按实际文档权限显示最高权限 %j", async (access, permissionKey) => {
    request.mockResolvedValueOnce(metadata(access, { pageType: "folder" }));
    expect(await loadImRepoDocPreview("team_2026", "session-a")).toMatchObject({ permissionKey });
  });

  it("文档查不到时降级，摘要失败时保留标题和文档图标", async () => {
    request.mockRejectedValueOnce(new Error("offline"));
    expect(await loadImRepoDocPreview("team_2026", "session-a")).toBeNull();
    request.mockResolvedValueOnce(metadata({ viewable: true }, { sourceExt: "pdf" }));
    request.mockRejectedValueOnce(new Error("preview unavailable"));
    expect(await loadImRepoDocPreview("team_2026", "session-a")).toMatchObject({
      title: "项目交接", excerpt: "", iconFileName: "doc.pdf",
    });
  });

  it("只合并同一登录会话的在途读取，每次新读取重新检查权限", async () => {
    request.mockResolvedValueOnce(metadata({ viewable: true }, { pageType: "folder" }));
    request.mockResolvedValueOnce(metadata({ viewable: false }));
    const first = loadImRepoDocPreview("team_2026", "session-a");
    const duplicate = loadImRepoDocPreview("team_2026", "session-a");
    const other = loadImRepoDocPreview("team_2026", "session-b");
    expect(duplicate).toBe(first);
    expect((await first)?.title).toBe("项目交接");
    expect(await other).toMatchObject({ inaccessible: true });
    request.mockResolvedValueOnce(metadata({ viewable: false }));
    expect(await loadImRepoDocPreview("team_2026", "session-a")).toMatchObject({ inaccessible: true });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("其他资料库调用继续按原口径传分享令牌和处理认证", async () => {
    request.mockResolvedValueOnce(metadata({ viewable: true }));
    await apiRepoPageBySlug("team_2026", "shared/link");
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      url: "/api/repo/s/team_2026?shareToken=shared%2Flink",
      suppressAuthRedirect: false,
      suppressErrorToast: false,
    }));
  });
});

it("纯文本摘要保留正文，去掉标题、注释和资源，截断时不切断表情", () => {
  const markdown = "# 项目交接\n<!--备注-->\n![图片](https://review.example)\n" + "甲".repeat(98) + "😀后";
  expect(formatImRepoDocExcerpt(markdown, "项目交接")).toBe("甲".repeat(98) + "…");
});
