import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRepoPageBySlug } from "@/servers/repo";
import { RefreshQueue } from "@/uni_modules/nuwax-data-cache/core/refresh-queue.uts";
import { loadUtsClass } from "./runtimeHarness";

import {
  ImRepoDocLink, formatImRepoDocExcerpt,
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

function documentFlow() {
  let stamp = "user-a";
  const Flow = loadUtsClass("components/im-message-cards/card-flow.uts", "CardFlow", {
    ImRepoDocLink, applyImRepoDocPreview, loadImRepoDocPreview,
    getImSessionStamp: () => stamp, getPersistentAuthSessionId: () => "owner",
    isWorkCommercialBlockedSync: () => false,
  }, "APP-ANDROID");
  const queue = new RefreshQueue(2, vi.fn(), vi.fn());
  const flow = new Flow(queue, stamp, "1", () => true, vi.fn(), vi.fn());
  const render = vi.fn();
  const mount = () => {
    const card = flow.bind("msg");
    card.document(parseImRepoDocLinks(link, origin)[0], render);
    return card;
  };
  return { queue, flow, render, mount, changeUser: () => { stamp = "user-b"; } };
}

it("资料卡滚动时冻结，可读确认后才显示同页摘要，静默换新不改其他行", async () => {
  vi.useFakeTimers();
  try {
    const { flow, queue, mount, render } = documentFlow();
    flow.rememberExcerpt(pageId, "原摘要");
    let finish!: (reply: unknown) => void;
    request.mockResolvedValueOnce(metadata({viewable: true}))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    queue.pause();
    mount();
    expect(request).not.toHaveBeenCalled();
    queue.resume();
    expect(render).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(render.mock.calls[0][0]).toMatchObject({ excerpt: "原摘要", resolving: false });
    queue.pause();
    finish({ code: "0000", data: { markdown: "新摘要" } });
    await vi.runAllTimersAsync();
    expect(render).toHaveBeenCalledTimes(1);
    queue.resume();
    await vi.runAllTimersAsync();
    expect(render.mock.calls[1][0]).toMatchObject({ excerpt: "新摘要", resolving: false });
    expect(flow.excerpt(pageId)).toBe("新摘要");
  } finally { vi.useRealTimers(); }
});

it.each(["denied", "deleted", "unmounted", "changed"])("资料卡 %s 时不展示缓存或过期回包", async action => {
  vi.useFakeTimers();
  try {
    const { flow, render, mount, changeUser } = documentFlow();
    flow.rememberExcerpt(pageId, "原摘要");
    request.mockResolvedValueOnce(action === "deleted" ? { code: "404" } : metadata({ viewable: action !== "denied" }, {pageType:"folder"}));
    const card = mount();
    if (action === "unmounted") card.dispose();
    if (action === "changed") changeUser();
    await vi.runAllTimersAsync();
    if (action === "unmounted" || action === "changed") expect(render).not.toHaveBeenCalled();
    else {
      expect(render).toHaveBeenCalledTimes(1);
      expect(render.mock.calls[0][0]).toMatchObject({ excerpt: "", title: "", inaccessible: action === "denied" });
    }
  } finally { vi.useRealTimers(); }
});

describe("聊天资料库卡片权限", () => {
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
