import { describe, expect, it, vi } from "vitest";
import { cleanSharedHttpUrl, singleSharedHttpUrl, sharedLinkCaption } from "@/utils/share/linkPreview.uts";
import { loadUtsClass } from "../im/runtimeHarness";

const forward = loadUtsClass("utils/im/imForwardSession.uts", "({ ImForwardAttachment, ImForwardSession })", {});
const linkPreview = loadUtsClass(
  "utils/share/linkPreview.uts",
  "({ extractFirstHttpUrl, siteNameOfUrl, parseSharedLinkHtml })",
  {},
) as {
  extractFirstHttpUrl: (text: string) => string;
  siteNameOfUrl: (url: string) => string;
  parseSharedLinkHtml: (html: string) => { title: string; desc: string; siteName: string };
};

function loadIncomingShare(options: {
  raw: string;
  privacy?: boolean;
  login?: boolean;
  route?: string;
  platform?: string;
  includeScheme?: boolean;
}) {
  const opened: any[] = [];
  const forwarded: any[] = [];
  const finished: Array<{ id: string; deleteFiles: boolean }> = [];
  const scope = {
    ...(forward as Record<string, unknown>),
    extractFirstHttpUrl: linkPreview.extractFirstHttpUrl,
    cleanSharedHttpUrl, singleSharedHttpUrl, sharedLinkCaption,
    hasAppPrivacyConsent: () => options.privacy !== false,
    hasLoginSession: () => options.login !== false,
    isOnLoginPage: () => false,
    getCurrentPages: () => [{ route: options.route ?? "pages/tab-shell/tab-shell" }],
    uni: { getEnterOptionsSync: () => ({}) },
    cleanupStaleShares: vi.fn(),
    listPendingShares: vi.fn(async () => options.raw),
    finishShare: (id: string, deleteFiles: boolean) => finished.push({ id, deleteFiles }),
    returnToSourceApp: vi.fn(() => true),
    openImForward: (session: any) => {
      forwarded.push(session);
      return true;
    },
    openIncomingShare: (session: any) => {
      opened.push(session);
      return true;
    },
    console,
  };
  const api = loadUtsClass(
    "utils/share/incomingShare.uts",
    options.includeScheme
      ? "({ consumePendingIncomingShare, finishIncomingShare, cleanupIncomingShareStale, noteIncomingShareScheme, returnToIncomingSourceApp })"
      : "({ consumePendingIncomingShare, finishIncomingShare, cleanupIncomingShareStale, returnToIncomingSourceApp })",
    scope,
    options.platform ?? "APP-ANDROID",
  ) as any;
  return { api, opened, forwarded, finished, scope };
}

describe("incoming share", () => {
  it.each(["APP-ANDROID", "APP-HARMONY"])("opens the share actions with the imported content on %s", async (platform) => {
    const raw = JSON.stringify([
      {
        id: "share-1",
        createdAt: 100,
        sourceAppId: "com.ss.iphone.article.News",
        sourceAppName: "今日头条",
        items: [
          { kind: "text", text: "看看这个" },
          { kind: "url", url: "https://example.com/a", text: "文章标题" },
          {
            kind: "image",
            fileName: "photo.jpg",
            mime: "image/jpeg",
            size: 128,
            localPath: "/cache/incoming-share/share-1/files/a.jpg",
          },
        ],
      },
    ]);
    const { api, opened, forwarded, finished, scope } = loadIncomingShare({ raw, platform });
    await expect(api.consumePendingIncomingShare()).resolves.toBe(true);
    expect(scope.cleanupStaleShares).toHaveBeenCalledOnce();
    expect(finished).toEqual([]);
    expect(opened).toHaveLength(1);
    expect(forwarded).toEqual([]);
    const session = opened[0];
    expect(session.mode).toBe("incoming_share");
    expect(session.shareId).toBe("share-1");
    expect(session.shareBody).toBe("看看这个\n文章标题\nhttps://example.com/a");
    expect(session.shareTitle).toBe("文章标题");
    expect(session.linkUrl).toBe("https://example.com/a");
    expect(session.linkTitle).toBe("文章标题");
    expect(session.sourceAppId).toBe("com.ss.iphone.article.News");
    expect(session.sourceAppName).toBe("今日头条");
    expect(session.attachments).toHaveLength(1);
    expect(session.attachments[0]).toMatchObject({
      kind: "image",
      fileName: "photo.jpg",
      mime: "image/jpeg",
      size: 128,
      localPath: "/cache/incoming-share/share-1/files/a.jpg",
    });
  });

  it("does not show share actions twice while the same share is still presenting", async () => {
    const raw = JSON.stringify([{ id: "share-dup", items: [{ kind: "text", text: "hello" }] }]);
    const { api, opened } = loadIncomingShare({ raw });
    await expect(api.consumePendingIncomingShare()).resolves.toBe(true);
    await expect(api.consumePendingIncomingShare()).resolves.toBe(false);
    expect(opened).toHaveLength(1);
  });

  it("skips invalid payloads and opens the next valid share exactly once", async () => {
    const raw = JSON.stringify([
      { id: "bad", createdAt: 100, items: [{ kind: "text", text: "" }] },
      { id: "good", createdAt: 101, items: [{ kind: "text", text: "hello" }] },
    ]);
    const { api, opened, finished } = loadIncomingShare({ raw });
    await expect(api.consumePendingIncomingShare()).resolves.toBe(true);
    expect(finished).toContainEqual({ id: "bad", deleteFiles: true });
    expect(opened).toHaveLength(1);
    expect(opened[0].shareId).toBe("good");
  });

  it("does not consume while privacy is not accepted, logged out, or already on im-forward", async () => {
    const raw = JSON.stringify([{ id: "s", items: [{ kind: "text", text: "hi" }] }]);
    const noPrivacy = loadIncomingShare({ raw, privacy: false });
    await expect(noPrivacy.api.consumePendingIncomingShare()).resolves.toBe(false);
    expect(noPrivacy.scope.listPendingShares).not.toHaveBeenCalled();

    const loggedOut = loadIncomingShare({ raw, login: false });
    await expect(loggedOut.api.consumePendingIncomingShare()).resolves.toBe(false);
    expect(loggedOut.scope.listPendingShares).not.toHaveBeenCalled();

    const alreadyForward = loadIncomingShare({ raw, route: "subpackages/pages/im-forward/im-forward" });
    await expect(alreadyForward.api.consumePendingIncomingShare()).resolves.toBe(false);
    expect(alreadyForward.scope.listPendingShares).not.toHaveBeenCalled();
  });

  it("extracts a link and title from text-only shares", async () => {
    const raw = JSON.stringify([
      { id: "link-text", items: [{ kind: "text", text: "文章标题 https://example.com/post/1" }] },
    ]);
    const { api, opened } = loadIncomingShare({ raw });
    await expect(api.consumePendingIncomingShare()).resolves.toBe(true);
    expect(opened[0].linkUrl).toBe("https://example.com/post/1");
    expect(opened[0].linkTitle).toBe("文章标题");
  });

  it("recognizes an article title, caption and short URL sent as separate fields", async () => {
    const url = "https://m.toutiao.com/is/example/";
    const { api, opened } = loadIncomingShare({ raw: JSON.stringify([{ id: "article", items: [
      { kind: "text", text: "推荐阅读" },
      { kind: "url", text: "文章标题", url: url + "。" },
    ] }]) });
    await expect(api.consumePendingIncomingShare()).resolves.toBe(true);
    expect(opened[0]).toMatchObject({ linkUrl: url, linkTitle: "文章标题" });
    expect(singleSharedHttpUrl(opened[0].shareBody)).toBe(url);
  });

  it("parses Open Graph metadata for link card previews", () => {
    const html = `<!doctype html><html><head>
      <title>备用标题</title>
      <meta property="og:title" content="小红书 &amp; 分享" />
      <meta property="og:description" content="一篇有用的笔记" />
      <meta property="og:site_name" content="小红书" />
      <meta property="og:image" content="https://img.example/cover.jpg" />
    </head><body></body></html>`;
    const preview = linkPreview.parseSharedLinkHtml(html);
    expect(preview.title).toBe("小红书 & 分享");
    expect(preview.desc).toBe("一篇有用的笔记");
    expect(preview.siteName).toBe("小红书");
    expect(preview.imageUrl).toBe("https://img.example/cover.jpg");
    expect(linkPreview.siteNameOfUrl("https://www.xiaohongshu.com/discovery/item/1")).toBe("xiaohongshu.com");
  });

  it("prefers the iOS share id carried by nuwax://share-forward", async () => {
    const raw = JSON.stringify([
      { id: "share-older", createdAt: 100, items: [{ kind: "text", text: "older" }] },
      { id: "share-target", createdAt: 101, items: [{ kind: "text", text: "target" }] },
    ]);
    const { api, opened } = loadIncomingShare({ raw, platform: "APP-IOS", includeScheme: true });
    expect(api.noteIncomingShareScheme("nuwax://share-forward?id=share-target")).toBe(true);
    expect(api.noteIncomingShareScheme("nuwax://open?url=qr")).toBe(false);
    await expect(api.consumePendingIncomingShare()).resolves.toBe(true);
    expect(opened).toHaveLength(1);
    expect(opened[0].shareId).toBe("share-target");
  });

  it.each(["APP-ANDROID", "APP-IOS"])("honors the native share action on %s", async (platform) => {
    const text = { kind: "text", text: "shared text" };
    const forward = loadIncomingShare({ platform, raw: JSON.stringify([{ id: "s", action: "forward", items: [text] }]) });
    await expect(forward.api.consumePendingIncomingShare()).resolves.toBe(true);
    expect(forward.forwarded[0]).toMatchObject({ shareId: "s", incomingAction: "forward" });
    expect(forward.opened).toEqual([]);

    const favorite = loadIncomingShare({ platform, raw: JSON.stringify([{ id: "s", action: "favorite", items: [text] }]) });
    await expect(favorite.api.consumePendingIncomingShare()).resolves.toBe(true);
    expect(favorite.opened[0]).toMatchObject({ shareId: "s", incomingAction: "favorite" });
    expect(favorite.forwarded).toEqual([]);
    expect(favorite.finished).toEqual([]);
  });

  it("forwards return-to-source requests to the native bridge", () => {
    const { api, scope } = loadIncomingShare({ raw: "[]" });
    expect(api.returnToIncomingSourceApp("com.ss.iphone.article.News")).toBe(true);
    expect(scope.returnToSourceApp).toHaveBeenCalledWith("com.ss.iphone.article.News");
  });

  it("forwards finish requests and ignores empty share ids", () => {
    const { api, finished } = loadIncomingShare({ raw: "[]" });
    api.finishIncomingShare("share-1", true);
    api.finishIncomingShare("", true);
    expect(finished).toEqual([{ id: "share-1", deleteFiles: true }]);
  });
});
