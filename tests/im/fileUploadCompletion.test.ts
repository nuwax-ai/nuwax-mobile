import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

afterEach(() => vi.useRealTimers());

function setup(platform: string) {
  let callbacks: any;
  let progress: any;
  const abort = vi.fn();
  const uni = {
    getStorageSync: () => "",
    uploadFile: vi.fn((options: any) => { callbacks = options; return { abort, onProgressUpdate: (fn: any) => { progress = fn; } }; }),
  };
  const upload = loadUtsClass("utils/fileUploader.uts", "uploadSingleFile", {
    uni, UTSJSONObject: class {}, UTSAndroid: { getAppContext: () => ({}) }, iosLocalFileExists: () => true,
    getUploadFileAction: () => "/upload", UPLOAD_MAX_FILE_MB: 100, ACCESS_TOKEN: "token", SUCCESS_CODE: "0000",
    UploadFileInfo: class {}, UploadFileStatus: { done: "done" }, t: (key: string) => key,
    orEmpty: (v: any) => v ?? "", orNumber: (v: any, fallback: number) => v ?? fallback,
    orString: (v: any, fallback: string) => v ?? fallback,
    applyBearerAuthorization: () => {}, applyXClientTypeHeader: () => {},
  }, platform);
  return { upload, uni, abort, callbacks: () => callbacks, progress: (value: number) => progress({ progress: value }) };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("resolves a native upload failure on %s", async (platform) => {
  const s = setup(platform);
  const result = s.upload("/tmp/video.mp4", "id");
  const error = Object.assign(new Error("network failed"), { errMsg: "upload failed", cause: new Error("connection reset") });
  s.callbacks().fail(error);
  await expect(result).resolves.toMatchObject({ success: false, error: "upload failed (connection reset)" });
  expect(s.abort).not.toHaveBeenCalled();
});

it("aborts and fails an upload that never calls back, while progress extends the deadline", async () => {
  vi.useFakeTimers();
  const s = setup("APP-ANDROID");
  const result = s.upload("/tmp/video.mp4", "id");
  await vi.advanceTimersByTimeAsync(120000);
  s.progress(20);
  await vi.advanceTimersByTimeAsync(179999);
  expect(s.abort).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toMatchObject({ success: false, error: "Mobile.FileUploader.networkError" });
  expect(s.abort).toHaveBeenCalledOnce();
  s.callbacks().fail({ errMsg: "late" });
});
