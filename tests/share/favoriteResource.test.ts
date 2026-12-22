import { expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

function loadFavoriteResource() {
  const add = vi.fn(async (_body: string) => ({ code: "0000", data: { id: "1" } }));
  const upload = vi.fn();
  const toast = vi.fn();
  const scope = {
    apiFavoriteAddNote: add,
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
    "({ favoriteResource, favoriteAttachmentBlock, favoriteResourceUrl, saveFavoriteBody })", scope) as any;
  return { api, add, upload, toast, scope };
}

it("favorites a protected WebView resource by its stable file path", async () => {
  const { api, add, upload } = loadFavoriteResource();
  await api.favoriteResource("https://nuwax.test/api/f/report.pdf?ak=temp&_ticket=abc", "Report.pdf");
  expect(add).toHaveBeenCalledWith("[Report.pdf](/api/f/report.pdf)");
  expect(upload).not.toHaveBeenCalled();
  expect(api.favoriteResourceUrl("https://other.test/api/f/report.pdf?signature=keep"))
    .toBe("https://other.test/api/f/report.pdf?signature=keep");
});

it("uploads local previews before creating an image favorite", async () => {
  const { api, add, upload } = loadFavoriteResource();
  upload.mockResolvedValueOnce({ success: true, file: { key: "asset.png" } });
  await api.favoriteResource("/tmp/photo.png", "", "image");
  expect(add).toHaveBeenCalledOnce();
  expect(add).toHaveBeenCalledWith("![image](/api/f/asset.png)");
});

it("reuses successful uploads when an incoming share is retried", async () => {
  const { api, scope, add, upload } = loadFavoriteResource();
  const Favorite = loadUtsClass("utils/share/incomingShareFavorite.uts", "IncomingShareFavorite",
    { ...scope, ...api, t: (key: string) => key }) as any;
  upload.mockResolvedValueOnce({ success: true, file: { key: "photo.png", size: 10 } })
    .mockResolvedValueOnce({ success: false })
    .mockResolvedValueOnce({ success: true, file: { key: "report.pdf", size: 20 } });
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
  expect(add).toHaveBeenCalledWith("Caption\n\n![image](/api/f/photo.png)\n\n[report.pdf](/api/f/report.pdf)");
});
