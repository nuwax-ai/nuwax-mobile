import { expect, it, vi } from "vitest";
import { classifyKind } from "@/utils/imChatAttachments.uts";
import { isIncomingSharePlaceholder } from "@/utils/share/sharePlaceholder.uts";
import { singleSharedHttpUrl, sharedLinkCaption, siteNameOfUrl } from "@/utils/share/linkPreview.uts";
import { loadUtsClass } from "../im/runtimeHarness";
import { resolveSharedLocation } from "@/servers/sharedLocation.uts";
import { locationBody, systemLocationPoint } from "@/utils/im/imLocationPicker.uts";

function loadFavoriteResource() {
  const add = vi.fn(async (_type: string, _data: Record<string, unknown>) => ({ code: "0000", data: { id: "1" } }));
  const upload = vi.fn();
  const toast = vi.fn();
  const scope = {
    apiFavoriteAddDirect: add,
    UTSJSONObject: class {},
    classifyKind,
    isIncomingSharePlaceholder,
    singleSharedHttpUrl, sharedLinkCaption, siteNameOfUrl,
    resolveSharedLocation, locationBody,
    apiResCode: (res: { code: string }) => res.code,
    apiResData: (res: { data: unknown }) => res.data,
    SUCCESS_CODE: "0000",
    getApiBaseUrl: () => "https://nuwax.test",
    getImSessionStamp: () => "account",
    hasLoginSession: () => true,
    generateFileUid: () => "upload",
    uploadSingleFile: upload,
    rememberFavoriteNoteFileSize: vi.fn(),
    removeQueryCompat: (url: string, key: string) => url.replace(new RegExp(`([?&])${key}=[^&#]*&?`), "$1").replace(/[?&]$/, ""),
    translateFn: (key: string) => key,
    emptyI18nParams: () => ({}),
    uni: { showToast: toast },
  };
  const api = loadUtsClass("utils/share/favoriteResource.uts",
    "({ favoriteResource, favoriteAttachmentBlock, favoriteResourceUrl, saveDirectFavorite })", scope) as any;
  return { api, add, upload, toast, scope };
}

it("favorites a protected WebView resource by its stable file path", async () => {
  const { api, add, upload } = loadFavoriteResource();
  await api.favoriteResource("https://nuwax.test/api/f/report.pdf?ak=temp&_ticket=abc", "Report.pdf");
  expect(add).toHaveBeenCalledWith("file", { fileUrl: "/api/f/report.pdf", fileKey: "report.pdf", fileName: "Report.pdf" });
  expect(upload).not.toHaveBeenCalled();
  expect(api.favoriteResourceUrl("https://other.test/api/f/report.pdf?signature=keep"))
    .toBe("https://other.test/api/f/report.pdf?signature=keep");
});

it("uploads local previews before creating an image favorite", async () => {
  const { api, add, upload } = loadFavoriteResource();
  upload.mockResolvedValueOnce({ success: true, file: { key: "asset.png" } });
  await api.favoriteResource("/tmp/photo.png", "", "image");
  expect(add).toHaveBeenCalledOnce();
  expect(add).toHaveBeenCalledWith("image", { fileUrl: "/api/f/asset.png", fileKey: "asset.png" });
});

it("reuses successful uploads when an incoming share is retried", async () => {
  const { api, scope, add, upload } = loadFavoriteResource();
  const Favorite = loadUtsClass("utils/share/incomingShareFavorite.uts", "IncomingShareFavorite",
    { ...scope, ...api, t: (key: string) => key }) as any;
  upload.mockResolvedValueOnce({ success: true, file: { key: "photo.png", size: 10, type: "image/png" } })
    .mockResolvedValueOnce({ success: false })
    .mockResolvedValueOnce({ success: true, file: { key: "report.pdf", size: 20, type: "application/pdf" } });
  const share = {
    shareBody: "Caption",
    linkUrl: "",
    attachments: [
      { kind: "image", fileName: "photo.png", localPath: "/local/photo.png" },
      { kind: "file", fileName: "report.pdf", localPath: "/local/report.pdf" },
    ],
  };
  const favorite = new Favorite();
  await expect(favorite.save(share)).rejects.toThrow("Mobile.FileUploader.uploadFailed");
  expect(add).not.toHaveBeenCalled();
  await favorite.save(share);
  expect(upload.mock.calls.map(([path]) => path)).toEqual(["/local/photo.png", "/local/report.pdf", "/local/report.pdf"]);
  expect(add).toHaveBeenCalledWith("markdown", { text: "Caption\n\n![image](/api/f/photo.png)\n\n[report.pdf](/api/f/report.pdf)" });
});

it.each([
  ["image", "photo.png", "image/png", "image"],
  ["file", "clip.mp4", "video/mp4", "video"],
  ["audio", "recording.m4a", "audio/mp4", "file"],
])("saves a single %s share by resource type and drops the share placeholder", async (kind, name, mime, itemType) => {
  const { api, scope, add, upload } = loadFavoriteResource();
  const Favorite = loadUtsClass("utils/share/incomingShareFavorite.uts", "IncomingShareFavorite",
    { ...scope, ...api, t: (key: string) => key }) as any;
  upload.mockResolvedValueOnce({ success: true, file: { key: name, size: 10, type: mime } });
  await new Favorite().save({ shareBody: "分享", attachments: [{ kind, fileName: name, localPath: "/local/" + name }] });
  expect(add).toHaveBeenCalledWith(itemType, { fileUrl: "/api/f/" + name, fileKey: name, fileName: name, fileSize: 10, mimeType: mime });
});

it("distinguishes plain text, Markdown, links and explicit coordinates", async () => {
  const { api, scope, add } = loadFavoriteResource();
  const Favorite = loadUtsClass("utils/share/incomingShareFavorite.uts", "IncomingShareFavorite",
    { ...scope, ...api, t: (key: string) => key }) as any;
  const save = (share: Record<string, unknown>) => new Favorite().save({ attachments: [], linkUrl: "", ...share });
  await save({ shareBody: "分享" });
  await save({ shareBody: "**说明**", shareHasMarkdown: true });
  await save({ shareBody: "文章\nhttps://example.test/post", linkUrl: "https://example.test/post", linkTitle: "文章" });
  await save({ shareBody: "geo:31.2,121.5" });
  expect(add.mock.calls).toEqual([
    ["text", { text: "分享" }],
    ["markdown", { text: "**说明**" }],
    ["link", { url: "https://example.test/post", title: "文章" }],
    ["location", { location: JSON.parse(locationBody(systemLocationPoint(31.2, 121.5))) }],
  ]);
});

it("saves an external map as a direct location before treating its HTTP URL as a link", async () => {
  const { api, scope, add } = loadFavoriteResource();
  const Favorite = loadUtsClass("utils/share/incomingShareFavorite.uts", "IncomingShareFavorite",
    { ...scope, ...api, t: (key: string) => key }) as any;
  const text = "在这里见面 https://uri.amap.com/marker?position=121.5,31.2&name=人民广场&address=上海";
  await new Favorite().save({ attachments: [], shareBody: text });
  expect(add).toHaveBeenCalledWith("location", { location: {
    latitude: 31.2, longitude: 121.5, name: "人民广场", address: "上海", provider: "amap",
  } });
  add.mockClear();
  await api.favoriteResource("https://uri.amap.com/marker?position=121.5,31.2&name=广场", "地图", "link");
  expect(add.mock.calls[0][0]).toBe("location");
});

it("reuses pending map resolution and stops saving after an account change", async () => {
  const { api, scope, add } = loadFavoriteResource();
  let done!: (point: any) => void;
  let stamp = "one";
  const resolve = vi.fn(() => new Promise(resolve => { done = resolve; }));
  const Favorite = loadUtsClass("utils/share/incomingShareFavorite.uts", "IncomingShareFavorite", {
    ...scope, ...api, getImSessionStamp: () => stamp, resolveSharedLocation: resolve, t: (key: string) => key,
  }) as any;
  const favorite = new Favorite();
  const session = { attachments: [], shareBody: "https://surl.amap.com/example" };
  const preview = favorite.location(session);
  const saving = favorite.save(session);
  stamp = "two";
  done({ latitude: 31.2, longitude: 121.5, name: "广场", address: "" });
  await preview;
  await expect(saving).rejects.toThrow("Mobile.Share.loginRequired");
  expect(resolve).toHaveBeenCalledOnce();
  expect(add).not.toHaveBeenCalled();
});

it("saves article shares with a separate caption and short URL as a link card", async () => {
  const { api, scope, add } = loadFavoriteResource();
  const Favorite = loadUtsClass("utils/share/incomingShareFavorite.uts", "IncomingShareFavorite",
    { ...scope, ...api, t: (key: string) => key }) as any;
  await new Favorite().save({ attachments: [], shareBody: "推荐阅读\n文章标题\nhttps://m.toutiao.com/is/example/。",
    linkTitle: "文章标题" }, { title: "网页标题", desc: "文章摘要", imageUrl: "https://example.test/cover.jpg" });
  expect(add).toHaveBeenCalledWith("link", { url: "https://m.toutiao.com/is/example/", title: "网页标题",
    text: "文章摘要", coverUrl: "https://example.test/cover.jpg" });
});
