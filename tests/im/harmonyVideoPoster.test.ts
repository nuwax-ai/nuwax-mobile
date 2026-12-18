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

it("requests a rotated remote video frame with portrait dimensions", async () => {
  const frame = { release: vi.fn() };
  const extractor = { fetchMetadata: vi.fn(async () => ({ videoWidth: "1920", videoHeight: "1080", videoOrientation: "90", duration: "12650" })), fetchFrameByTime: vi.fn(async () => frame) };
  const media = { AVImageQueryOptions: { AV_IMAGE_QUERY_NEXT_SYNC: 0 } };
  const image = { createImagePacker: () => ({ packToData: async () => new ArrayBuffer(1), release: () => {} }) };
  const fs = { openSync: () => ({ fd: 1 }), writeSync: () => {}, closeSync: () => {}, OpenMode: { READ_WRITE: 1, CREATE: 2, TRUNC: 4 } };
  const UTSHarmony = { getUIAbilityContext: () => ({ getApplicationContext: () => ({ filesDir: "/cache" }) }) };
  const extract = loadUtsClass("uni_modules/nuwax-video-cover/utssdk/app-harmony/index.uts", "extractFrame", { media, image, fs, UTSHarmony }, "APP-HARMONY");
  const info = { seconds: 0 };
  await extract(extractor, info, false);
  expect(info.seconds).toBe(12.65);
  const cached = { seconds: 0 };
  expect(await extract(extractor, cached, true)).toBe("");
  expect(cached.seconds).toBe(12.65);
  expect(extractor.fetchFrameByTime).toHaveBeenCalledOnce();
  expect(extractor.fetchFrameByTime).toHaveBeenCalledWith(0, 0, { width: 180, height: 320 });
  expect(frame.release).toHaveBeenCalledOnce();
});
