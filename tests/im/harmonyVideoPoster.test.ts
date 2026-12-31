import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function setup(rotation = "90") {
  const close = vi.fn();
  const extractor = { fdSrc: {}, fetchMetadata: vi.fn(async () => ({ videoWidth: "1920", videoHeight: "1080", videoOrientation: rotation })), release: vi.fn(async () => {}) };
  const fs = { openSync: vi.fn(() => ({ fd: 9 })), closeSync: close, OpenMode: { READ_ONLY: 0 } };
  const media = { createAVMetadataExtractor: vi.fn(async () => extractor), AVImageQueryOptions: { AV_IMAGE_QUERY_NEXT_SYNC: 0 } };
  const fetch = loadUtsClass("uni_modules/nuwax-harmony-album-picker/utssdk/app-harmony/index.uts", "fetchVideoFirstFrame", { fs, media }, "APP-HARMONY");
  return { fetch, close, extractor };
}

it("asks the native proportional extractor for a bounded video frame", async () => {
  const { fetch } = setup();
  const frame = { width: 157, height: 280 };
  const generator = { fetchScaledFrameByTime: vi.fn(async () => frame), fetchFrameByTime: vi.fn() };
  expect(await fetch(generator, "/video.mp4")).toBe(frame);
  expect(generator.fetchScaledFrameByTime).toHaveBeenCalledWith(0, 0, { width: 280, height: 0 });
  expect(generator.fetchFrameByTime).not.toHaveBeenCalled();
});

it("uses rotated proportional dimensions and an independent metadata handle on older systems", async () => {
  const { fetch, extractor, close } = setup();
  const generator = { fetchScaledFrameByTime: vi.fn(async () => { throw new Error("unsupported"); }),
    fetchFrameByTime: vi.fn((_time, _mode, size, callback) => callback(null, size)) };
  expect(await fetch(generator, "/video.mp4")).toEqual({ width: 157, height: 280 });
  expect(extractor.fdSrc).toEqual({ fd: 9 });
  expect(extractor.release).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledWith({ fd: 9 });
});

it.each([
  ["1920", "1080", "90", 450, 800],
  ["1080", "2400", "0", 360, 800],
  ["320", "180", "0", 320, 180],
] as const)("按长边 800 等比取帧且不放大小视频 %s × %s 旋转 %s", async (videoWidth, videoHeight, videoOrientation, width, height) => {
  const frame = { release: vi.fn() };
  const extractor = { fetchMetadata: vi.fn(async () => ({ videoWidth, videoHeight, videoOrientation, duration: "12650" })), fetchFrameByTime: vi.fn(async () => frame) };
  const media = { AVImageQueryOptions: { AV_IMAGE_QUERY_NEXT_SYNC: 0 } };
  const packToData = vi.fn(async () => new ArrayBuffer(1));
  const image = { createImagePacker: () => ({ packToData, release: () => {} }) };
  const fs = { openSync: () => ({ fd: 1 }), writeSync: () => 1, closeSync: () => {}, OpenMode: { READ_WRITE: 1, CREATE: 2, TRUNC: 4 } };
  const UTSHarmony = { getUIAbilityContext: () => ({ getApplicationContext: () => ({ filesDir: "/cache" }) }) };
  const extract = loadUtsClass("uni_modules/nuwax-video-cover/utssdk/app-harmony/index.uts", "extractFrame", { media, image, fs, UTSHarmony }, "APP-HARMONY");
  const info = { seconds: 0 };
  await extract(extractor, info, false);
  expect(info.seconds).toBe(12.65);
  const cached = { seconds: 0 };
  expect(await extract(extractor, cached, true)).toBe("");
  expect(cached.seconds).toBe(12.65);
  expect(extractor.fetchFrameByTime).toHaveBeenCalledOnce();
  expect(extractor.fetchFrameByTime).toHaveBeenCalledWith(0, 0, { width, height });
  expect(packToData).toHaveBeenCalledWith(frame, { format: "image/jpeg", quality: 78 });
  expect(frame.release).toHaveBeenCalledOnce();
});


it("uses a bounded fallback frame and releases both Harmony readers when the first frame fails", async () => {
  const frame = { release: vi.fn() };
  const generator = { fetchScaledFrameByTime: vi.fn().mockRejectedValue(new Error("first frame")), release: vi.fn() };
  const reader = { fetchMetadata: async () => ({ duration: "300", videoWidth: "1920", videoHeight: "1080" }),
    fetchFrameByTime: vi.fn(async () => frame), release: vi.fn() };
  const media = { createAVMetadataExtractor: async () => reader, createAVImageGenerator: async () => generator,
    AVImageQueryOptions: { AV_IMAGE_QUERY_NEXT_SYNC: 0, AV_IMAGE_QUERY_CLOSEST_SYNC: 2 } };
  const image = { createImagePacker: () => ({ packToData: async () => new ArrayBuffer(2), release: vi.fn() }) };
  const fs = { openSync: () => ({ fd: 3 }), closeSync: vi.fn(), writeSync: () => 1, unlinkSync: vi.fn(),
    OpenMode: { READ_ONLY: 0, READ_WRITE: 1, CREATE: 2, TRUNC: 4 } };
  const UTSHarmony = { getUIAbilityContext: () => ({ getApplicationContext: () => ({ filesDir: "/cache" }) }) };
  const create = loadUtsClass("uni_modules/nuwax-video-cover/utssdk/app-harmony/index.uts", "createCover", { media, image, fs, UTSHarmony }, "APP-HARMONY");
  const info = { seconds: 0 };
  expect(await create("/sample.mp4", info, false)).toBe("");
  expect(generator.fetchScaledFrameByTime).toHaveBeenCalledWith(0, 0, { width: 800, height: 0 });
  expect(reader.fetchFrameByTime).toHaveBeenCalledWith(150000, 2, { width: 800, height: 450 });
  expect(info.seconds).toBe(0.3);
  expect(fs.unlinkSync).toHaveBeenCalledOnce(); // incomplete JPEG
  expect(fs.closeSync).toHaveBeenCalledTimes(3);
  for (const resource of [reader, generator, frame]) expect(resource.release).toHaveBeenCalledOnce();
});
