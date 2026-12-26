import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";

function previewResolver() {
  const source = readFileSync("utils/fileUploader.uts", "utf8");
  const code = source.slice(source.indexOf("export function resolveLocalVideoPreviewPath("), source.indexOf("/** 上传体积闸门"));
  const queues = { io: [] as Function[], main: [] as Function[] };
  const cachedPaths = new Map<string, string>();
  const files = new Set<string>();
  const prepare = vi.fn(() => { files.add("/cache/preview.mp4"); return "/cache/preview.mp4"; });
  const scope = {
    localVideoPreviewPaths: cachedPaths,
    File: class { constructor(private path: string) {} exists() { return files.has(this.path); } length() { return files.has(this.path) ? 100 : 0; } },
    prepareUploadFilePath: prepare, generateFileUid: () => "123",
    UTSAndroid: { getDispatcher: (name: "io" | "main") => ({ async: (callback: Function) => queues[name].push(callback) }) },
  };
  const js = transformSync(code.replace("export function", "function"), { loader: "ts" }).code;
  const resolve = new Function("scope", `with(scope){${js};return resolveLocalVideoPreviewPath;}`)(scope);
  return { resolve, prepare, queues, cachedPaths };
}

describe("local video playback paths", () => {
  it("copies Android content URI on IO, then resolves on the main thread without uploading", async () => {
    const h = previewResolver();
    const pending = h.resolve("content://media/video/123");
    expect(h.prepare).not.toHaveBeenCalled();
    expect(h.queues.io).toHaveLength(1);
    h.queues.io.shift()!(null);
    expect(h.prepare).toHaveBeenCalledWith("content://media/video/123", "preview-123", "mp4");
    expect(h.cachedPaths.size).toBe(0);
    h.queues.main.shift()!(null);
    expect(await pending).toBe("/cache/preview.mp4");
    expect(await h.resolve("content://media/video/123")).toBe("/cache/preview.mp4");
    expect(h.prepare).toHaveBeenCalledOnce();
  });
  it("rejects a read failure without returning an unusable content URI", async () => {
    const h = previewResolver();
    h.prepare.mockImplementation(() => { throw new Error("URI permission expired"); });
    const pending = h.resolve("content://video/1");
    const assertion = expect(pending).rejects.toThrow("URI permission expired");
    h.queues.io.shift()!(null);
    h.queues.main.shift()!(null);
    await assertion;
    expect(h.cachedPaths.size).toBe(0);
  });
});

function previewPage() {
  let load!: (query: { src: string }) => void;
  const source = readFileSync("subpackages/pages/im-video-preview/im-video-preview.uvue", "utf8");
  const script = source.split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^\s*import .+;\s*$/gm, "")
    .replace(/\/\/ #ifdef MP-WEIXIN[\s\S]*?\/\/ #endif/g, "");
  const scope = {
    ref: (value: any) => ({ value }),
    nextTick: (callback: Function) => { callback(); },
    onLoad: (fn: typeof load) => { load = fn; },
    onReady: vi.fn(), onHide: vi.fn(), onUnload: vi.fn(), onShow: vi.fn(),
    emptyI18nParams: () => ({}), t: (key: string) => key,
    uni: { getElementById: vi.fn((): any => null), showToast: vi.fn() },
    resolveLocalVideoPreviewPath: vi.fn(() => new Promise<string>(() => {})),
  };
  const js = transformSync(script, { loader: "ts" }).code;
  new Function("scope", `with(scope){${js}}`)(scope);
  return { load, resolve: scope.resolveLocalVideoPreviewPath };
}

describe("staged video preview paths", () => {
  it.each([
    "content://com.android.providers.media.documents/document/primary%3AMovies%2F100%25.mp4",
    "/var/mobile/tmp/视频 100%25.mov",
  ])("preserves the authorized URI after the router decodes its query: %s", path => {
    const h = previewPage();
    h.load({ src: path });
    expect(h.resolve).toHaveBeenCalledWith(path);
  });

  it("also preserves URI escapes when a platform supplies an encoded query value", () => {
    const h = previewPage();
    const path = "content://com.android.providers.media.documents/document/video%3A161040";
    h.load({ src: encodeURIComponent(path) });
    expect(h.resolve).toHaveBeenCalledWith(path);
  });
});
