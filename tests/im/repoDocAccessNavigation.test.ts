import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function fixture(result: unknown, active = true) {
  const request = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  const open = vi.fn();
  const toast = vi.fn();
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    ref: (value: unknown) => ({ value }),
    apiRepoPageBySlug: request,
    apiResData: (response: { data: unknown }) => response.data,
    isApiSuccess: (response: { code: string }) => response.code === "0000",
    resolveRepoRequestOrigin: () => "https://example.test",
    handleExternalLinkInWebview: open,
    uni: { showToast: toast },
    t: (key: string) => key,
  }, "H5");
  const preview = new Preview({
    gestures: { rowPressFired: false, pageTapSwallowed: () => false },
    messageActions: { multiSwallow: () => false },
    session: { isChatActive: () => active },
  });
  return { preview, request, open, toast };
}

const row = { status: 1, local: false };
const link = { raw: "/repo/doc/abcdef", slug: "abcdef", title: "", inaccessible: true };

it("打开前再次核对拒绝权限，不打开页面", async () => {
  const f = fixture({ code: "0000", data: { myAccess: { viewable: false } } });
  await f.preview.handleRepoDocLinkTap(row, link);
  expect(f.request).toHaveBeenCalledWith("abcdef", "", true, true);
  expect(f.toast).toHaveBeenCalledWith({ title: "Mobile.ImDocCard.noAccess", icon: "none" });
  expect(f.open).not.toHaveBeenCalled();
});

it.each([
  { code: "0000", data: { myAccess: { viewable: true } } },
  new Error("network unavailable"),
])("权限已恢复或暂时无法核实时交由文档页处理", async (result) => {
  const f = fixture(result);
  await f.preview.handleRepoDocLinkTap(row, link);
  expect(f.toast).not.toHaveBeenCalled();
  expect(f.open).toHaveBeenCalledWith("https://example.test/repo/doc/abcdef", "");
});

it("离开会话后不响应迟到的权限结果", async () => {
  const f = fixture({ code: "0000", data: { myAccess: { viewable: false } } }, false);
  await f.preview.handleRepoDocLinkTap(row, link);
  expect(f.toast).not.toHaveBeenCalled();
  expect(f.open).not.toHaveBeenCalled();
});
