import { expect, it, vi } from "vitest";
import { LocalMediaEntry, LocalMediaIndex, localMediaResourceKey } from "../../utils/im/localMediaIndex.uts";
import { loadUtsClass } from "./runtimeHarness";

it.each(["APP-HARMONY", "APP-ANDROID", "APP-IOS"])("shares completed media across views, and isolates accounts on %s", async (platform) => {
  let account = "alice";
  const files = new Map<string, number>([["/tmp/image.jpg", 1234]]);
  const storage = new Map<string, string>();
  const fs = {
    accessSync: (path: string) => { if (path.endsWith("index-v1.json") && !storage.has(path)) throw new Error("missing"); }, mkdirSync: () => {},
    readFileSync: (path: string) => storage.get(path) ?? "",
    writeFileSync: (path: string, value: string) => storage.set(path, value),
    renameSync: (from: string, to: string) => { storage.set(to, storage.get(from)!); storage.delete(from); },
    readdirSync: () => [...files.keys()].filter((path) => path.startsWith("/data/nuwax-media/")).map((path) => path.split("/").pop()!),
    statSync: (path: string) => { if (!files.has(path)) throw new Error("missing"); return [{ stats: { size: files.get(path) } }]; },
    unlinkSync: (path: string) => { if (!files.delete(path)) throw new Error("missing"); },
    stat: ({ path, success, fail }: any) => files.has(path) ? success({ stats: [{ stats: { size: files.get(path) } }] }) : fail({}),
    copyFile: ({ srcPath, destPath, success }: any) => { files.set(destPath, files.get(srcPath)!); success({}); },
    unlink: ({ filePath }: any) => files.delete(filePath),
  };
  const api = loadUtsClass("utils/im/localMediaCache.uts", "({ resolveLocalMediaFile, lookupLocalMediaFile })", {
    uni: { env: { USER_DATA_PATH: "/data" }, getFileSystemManager: () => fs },
    getApiBaseUrl: () => "https://app.test", getImSessionStamp: () => account,
    getCachedMyInfo: () => ({ userId: account }), recordDiagnosticMeasurements: vi.fn(),
    LocalMediaEntry, LocalMediaIndex, localMediaResourceKey, setTimeout: () => 1,
  }, platform);
  const fetch = vi.fn(async () => "/tmp/image.jpg");
  const url = "/api/f/s3/b/a.jpg?ak=old&w=192";
  const [a, b] = await Promise.all([
    api.resolveLocalMediaFile(url, "avatar", "group-a", fetch),
    api.resolveLocalMediaFile(url, "avatar", "group-b", fetch),
  ]);
  expect(a).toBe(b);
  expect(a).toMatch(/^\/data\/nuwax-media\//);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await api.lookupLocalMediaFile("/api/f/s3/b/a.jpg?w=192&ak=new", "image", "group-c")).toBe(a);
  const index = JSON.parse([...storage.values()][0]);
  expect(index.entries[0].uses.sort()).toEqual(["avatar|group-a", "avatar|group-b", "image|group-c"]);
  expect(JSON.stringify(index)).not.toContain("ak=old");
  account = "bob";
  expect(await api.lookupLocalMediaFile(url, "avatar", "group-a")).toBe("");
  expect(await api.resolveLocalMediaFile(url, "avatar", "group-a", fetch)).not.toBe(a);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("falls back to the loader when the file is too large", async () => {
  const fs = { accessSync: (path: string) => { if (path.endsWith("index-v1.json")) throw new Error("missing"); }, mkdirSync: () => {}, readdirSync: () => [], stat: ({ success }: any) => success({ stats: [{ stats: { size: 65 * 1024 * 1024 } }] }) };
  const api = loadUtsClass("utils/im/localMediaCache.uts", "({ resolveLocalMediaFile })", {
    uni: { env: { USER_DATA_PATH: "/data" }, getFileSystemManager: () => fs, getStorageSync: () => "" },
    getApiBaseUrl: () => "https://app.test", getImSessionStamp: () => "session",
    getCachedMyInfo: () => ({ userId: "alice" }), recordDiagnosticMeasurements: vi.fn(),
    LocalMediaEntry, LocalMediaIndex, localMediaResourceKey, setTimeout: () => 1,
  }, "APP-HARMONY");
  expect(await api.resolveLocalMediaFile("/api/f/s3/b/large.mp4", "video", "g", async () => "/tmp/video.mp4")).toBe("/tmp/video.mp4");
});

function recoveryHarness(initialIndex: string | null, initialFiles: Record<string, number>, getSessionStamp: () => string = () => "session") {
  const dir = "/data/nuwax-media/";
  const indexPath = `${dir}index-v1.json`;
  const files = new Map(Object.entries(initialFiles).map(([name, size]) => [dir + name, size]));
  files.set("/tmp/source", 1024);
  const storage = new Map<string, string>();
  if (initialIndex != null) storage.set(indexPath, initialIndex);
  const fs = {
    accessSync: (path: string) => { if (path === indexPath && !storage.has(path)) throw new Error("missing"); },
    mkdirSync: () => {},
    readFileSync: (path: string) => storage.get(path) ?? "",
    writeFileSync: (path: string, value: string) => storage.set(path, value),
    renameSync: (from: string, to: string) => { storage.set(to, storage.get(from)!); storage.delete(from); },
    readdirSync: () => [...files.keys()].filter((path) => path.startsWith(dir)).map((path) => path.slice(dir.length)),
    statSync: (path: string) => { if (!files.has(path)) throw new Error("missing"); return [{ stats: { size: files.get(path) } }]; },
    unlinkSync: (path: string) => { if (!files.delete(path)) throw new Error("missing"); },
    stat: ({ path, success, fail }: any) => files.has(path) ? success({ stats: [{ stats: { size: files.get(path) } }] }) : fail({}),
    copyFile: ({ srcPath, destPath, success }: any) => { files.set(destPath, files.get(srcPath)!); success({}); },
    unlink: ({ filePath }: any) => files.delete(filePath),
  };
  const open = () => loadUtsClass("utils/im/localMediaCache.uts", "({ resolveLocalMediaFile, lookupLocalMediaFile })", {
    uni: { env: { USER_DATA_PATH: "/data" }, getFileSystemManager: () => fs },
    getApiBaseUrl: () => "https://app.test", getImSessionStamp: getSessionStamp,
    getCachedMyInfo: () => ({ userId: "alice" }), recordDiagnosticMeasurements: vi.fn(),
    LocalMediaEntry, LocalMediaIndex, localMediaResourceKey, setTimeout: () => 1,
  }, "APP-HARMONY");
  return { dir, indexPath, files, storage, fs, open };
}

it("writes an empty index before the first copy and recovers an interrupted copy on restart", async () => {
  const h = recoveryHarness(null, { "user-photo.jpg": 100 });
  let copiedPath = "";
  let indexAtCopy: string | undefined;
  let signalCopy!: () => void;
  const copyStarted = new Promise<void>((resolve) => { signalCopy = resolve; });
  h.fs.copyFile = ({ srcPath, destPath }: any) => {
    indexAtCopy = h.storage.get(h.indexPath);
    copiedPath = destPath;
    h.files.set(destPath, h.files.get(srcPath)!);
    signalCopy();
    // Simulate process death before the copy callback and index commit.
  };
  void h.open().resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source");
  await copyStarted;
  expect(JSON.parse(indexAtCopy!)).toEqual({ entries: [] });
  expect(copiedPath).toContain("nuwax-cache-v1-");
  expect(h.files.has(copiedPath)).toBe(true);

  await h.open().lookupLocalMediaFile("/api/f/s3/a.jpg", "image", "");
  expect(h.files.has(copiedPath)).toBe(false);
  expect(h.files.has(h.dir + "user-photo.jpg")).toBe(true);
  expect(JSON.parse(h.storage.get(h.indexPath)!)).toEqual({ entries: [] });
});

it("reconciles only confirmed cache files and preserves unknown and legacy orphans", async () => {
  const now = Date.now();
  const entry = (name: string, key: string, storedAt: number) => ({ key, path: `/data/nuwax-media/${name}`, bytes: 20, storedAt, conversations: [], uses: [] });
  const entries = [entry("1-1.jpg", "", now), entry("2-2.jpg", "expired", now - 6 * 3600000 - 1), entry("3-3.jpg", "fresh", now)];
  const h = recoveryHarness(JSON.stringify({ entries }), { "1-1.jpg": 20, "2-2.jpg": 20, "3-3.jpg": 20, "4-4.jpg": 20, "nuwax-cache-v1-5-5.jpg": 20, "user-photo.jpg": 20 });
  await h.open().lookupLocalMediaFile("/api/f/s3/a.jpg", "image", "");
  expect([...h.files.keys()]).toEqual(expect.arrayContaining([h.dir + "3-3.jpg", h.dir + "4-4.jpg", h.dir + "user-photo.jpg"]));
  expect(h.files.has(h.dir + "1-1.jpg")).toBe(false);
  expect(h.files.has(h.dir + "2-2.jpg")).toBe(false);
  expect(h.files.has(h.dir + "nuwax-cache-v1-5-5.jpg")).toBe(false);
  expect(JSON.parse(h.storage.get(h.indexPath)!).entries.map((e: any) => e.key)).toEqual(["fresh"]);
});

it("starts a separate download when the same account has a new session", async () => {
  let stamp = "session-before-logout";
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {}, () => stamp);
  h.files.set("/tmp/old-session", 100);
  h.files.set("/tmp/new-session", 200);
  const api = h.open();
  let finishOld!: (path: string) => void;
  const oldDownload = new Promise<string>((resolve) => { finishOld = resolve; });
  const fetch = vi.fn()
    .mockImplementationOnce(() => oldDownload)
    .mockImplementationOnce(async () => "/tmp/new-session");
  const url = "/api/f/s3/b/a.jpg";

  const oldRequest = api.resolveLocalMediaFile(url, "image", "", fetch);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(fetch).toHaveBeenCalledTimes(1);
  stamp = "session-after-login";
  const newRequest = api.resolveLocalMediaFile(url, "image", "", fetch);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  finishOld("/tmp/old-session");
  const [oldResult, newResult] = await Promise.all([oldRequest, newRequest]);

  expect(fetch).toHaveBeenCalledTimes(2);
  expect(oldResult).toBe("");
  expect(newResult).not.toBe("");
  expect(newResult).not.toBe("/tmp/old-session");
  expect(h.files.get(newResult)).toBe(200);
});

it("reuses the same cache entry after one hour, including after reopening the index", async () => {
  const clock = vi.spyOn(Date, "now");
  const start = 2000000000000;
  clock.mockReturnValue(start);
  try {
    const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
    const api = h.open();
    const fetch = vi.fn(async () => "/tmp/source");
    const url = "/api/f/s3/b/a.jpg";
    const cached = await api.resolveLocalMediaFile(url, "image", "", fetch);
    expect(cached).toContain("nuwax-cache-v1-");
    clock.mockReturnValue(start + 3600000 + 1);
    expect.soft(await api.lookupLocalMediaFile(url, "image", "")).toBe(cached);
    expect.soft(await h.open().lookupLocalMediaFile(url, "image", "")).toBe(cached);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

it.each(["{broken", '{"entries":{}}', null])("does not delete or overwrite when the index is corrupt or missing", async (raw) => {
  const h = recoveryHarness(raw, { "nuwax-cache-v1-5-5.jpg": 100, "user-photo.jpg": 100 });
  const api = h.open();
  expect(await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source")).toBe("/tmp/source");
  expect(h.files.has(h.dir + "nuwax-cache-v1-5-5.jpg")).toBe(true);
  expect(h.files.has(h.dir + "user-photo.jpg")).toBe(true);
  expect(h.storage.get(h.indexPath)).toBe(raw ?? undefined);
});

it("keeps failed deletions counted and refuses new writes when the quota is full", async () => {
  const name = "nuwax-cache-v1-5-5.jpg";
  const h = recoveryHarness(JSON.stringify({ entries: [] }), { [name]: 256 * 1024 * 1024 });
  h.fs.unlinkSync = () => { throw new Error("denied"); };
  const api = h.open();
  expect(await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source")).toBe("/tmp/source");
  expect(h.files.has(h.dir + name)).toBe(true);
});

it("stops writing after an index commit fails", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), {});
  h.fs.renameSync = () => { throw new Error("denied"); };
  const api = h.open();
  expect(await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source")).toBe("/tmp/source");
  expect(await api.resolveLocalMediaFile("/api/f/s3/b.jpg", "image", "", async () => "/tmp/source")).toBe("/tmp/source");
  expect([...h.files.keys()].filter((path) => path.startsWith(h.dir))).toEqual([]);
});

it("counts unindexed legacy files against the global quota and preserves active paths", async () => {
  const h = recoveryHarness(JSON.stringify({ entries: [] }), { "4-4.jpg": 256 * 1024 * 1024 });
  const api = h.open();
  expect(await api.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source")).toBe("/tmp/source");
  expect(h.files.has(h.dir + "4-4.jpg")).toBe(true);

  const fresh = recoveryHarness(JSON.stringify({ entries: [] }), {});
  const cache = fresh.open();
  const active = await cache.resolveLocalMediaFile("/api/f/s3/a.jpg", "image", "", async () => "/tmp/source");
  expect(active).toContain("nuwax-cache-v1-");
  expect(await cache.lookupLocalMediaFile("/api/f/s3/a.jpg", "image", "")).toBe(active);
  expect(fresh.files.has(active)).toBe(true);
});
