import { createServer as httpServer } from "node:http";
import { createServer as tcpServer, type Socket } from "node:net";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { transformSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { LocalMediaEntry, LocalMediaIndex, localMediaResourceKey } from "../../utils/im/localMediaIndex.uts";
import { LocalMediaSummary, mediaEntryUses, mediaUseMatches, summarizeLocalMedia } from "../../utils/im/localMediaManagement.uts";

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("reuses playback ranges and persisted images across restart on %s", async (platform) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "im-video-range-"));
  const video = Buffer.alloc(48000);
  for (let i = 0; i < video.length; i++) video[i] = (i * 7 + 11) % 251;
  const large = Buffer.alloc(10 * 1024 * 1024 + 177840, 41);
  const secondVideo = Buffer.from(video).reverse();
  // 相同的 .mp4 后缀，只有第一条在尾部包含完整的 HEVC 配置。
  video.writeUInt32BE(40, 47800);
  video.write("hvcC", 47804);
  video[47808] = 1;
  secondVideo.writeUInt32BE(15, 64);
  secondVideo.write("hvcC", 68);
  secondVideo[72] = 1;
  const requested: Array<[number, number]> = [];
  let secondRequests = 0;
  const origin = httpServer((req, res) => {
    if (req.url === "/signed" || req.url === "/signed2") {
      res.writeHead(302, { Location: req.url === "/signed" ? "/movie" : "/movie2" }).end(); return;
    }
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d+)$/);
    if (!range) { res.writeHead(400).end(); return; }
    const start = Number(range[1]), end = Number(range[2]);
    const source = req.url === "/large" ? large : req.url === "/movie2" ? secondVideo : video;
    if (source === video) requested.push([start, end]);
    else if (source === secondVideo) secondRequests++;
    res.writeHead(206, { "Content-Range": `bytes ${start}-${end}/${source.length}` }).end(source.subarray(start, end + 1));
  });
  await new Promise<void>(done => origin.listen(0, "127.0.0.1", done));
  const port = (origin.address() as { port: number }).port;
  const host = `http://127.0.0.1:${port}`;
  const servers = new Map<string, ReturnType<typeof tcpServer>>();
  const clients = new Map<string, Socket>();
  let receive: (id: string, head: string) => void;
  const transport = {
    listenVideoRequests(listener: typeof receive) { receive = listener; },
    startVideoServer(ready: (root: string) => void) {
      let root = "";
      const request = receive;
      const server = tcpServer(socket => {
        const id = root + "/" + randomUUID();
        clients.set(id, socket);
        socket.once("data", head => request(id, head.toString("ascii")));
        socket.on("error", () => {});
        socket.on("close", () => clients.delete(id));
      }).listen(0, "127.0.0.1", () => {
        root = `http://127.0.0.1:${(server.address() as { port: number }).port}/${randomUUID()}`;
        servers.set(root, server);
        ready(root);
      });
    },
    stopVideoServer(root: string) { servers.get(root)?.close(); },
    endVideoSocket(id: string) { clients.get(id)?.end(); },
    writeVideoSocket(id: string, data: ArrayBuffer, done: (ok: boolean) => void) {
      const socket = clients.get(id);
      if (!socket) { done(false); return; }
      socket.write(Buffer.from(data), err => done(!err));
    },
    async readVideoRange(url: string, range: string, _limit: number, done: Function) {
      const res = await fetch(url, { headers: { Range: range } });
      done(res.status, res.headers.get("Content-Range"), await res.arrayBuffer());
    },
  };
  const stats = (path: string) => [{ stats: fs.statSync(path) }];
  const fileSystem = {
    accessSync: (path: string) => { if (platform !== "APP-IOS") fs.accessSync(path); }, mkdirSync: (p: string) => fs.mkdirSync(p, { recursive: true }),
    readdirSync: fs.readdirSync, statSync: stats, unlinkSync: fs.unlinkSync,
    unlink({ filePath, success, fail }: any) { fs.unlink(filePath, err => err ? fail(err) : success()); },
    stat({ path, success, fail }: any) { try { success({ stats: stats(path) }); } catch { fail(); } },
    copyFile({ srcPath, destPath, success, fail }: any) {
      fs.copyFile(srcPath, destPath, error => error ? fail(error) : success());
    },
    writeFileSync(p: string, data: ArrayBuffer | string, encoding?: string | null) {
      // Harmony validates encoding even for ArrayBuffers. Only omission selects its default.
      if (platform === "APP-HARMONY" && encoding === null) throw new Error("writeFileSync:fail encoding");
      fs.writeFileSync(p, typeof data === "string" ? data : Buffer.from(data));
    },
    readFileSync(p: string, encoding: string | null) {
      const bytes = fs.readFileSync(/* @fixture */ p);
      if (encoding) return bytes.toString(encoding === "base64" ? "base64" : "utf8");
      // iOS can bridge a 9-byte probe as an ArrayBuffer of the right length filled with zeros.
      if (platform === "APP-IOS" && bytes.length === 9) return new ArrayBuffer(9);
      // Exercise a bridged byte view with a nonzero offset as well as a plain ArrayBuffer.
      if (platform === "APP-IOS") return Buffer.concat([Buffer.from([42]), bytes]).subarray(1);
      return Uint8Array.from(bytes).buffer;
    },
  };
  const uni = { env: { USER_DATA_PATH: dir, CACHE_PATH: dir }, getFileSystemManager: () => fileSystem };
  let account = "alice";
  const state = { uni, getImSessionStamp: () => account, getCachedMyInfo: () => ({ userId: account }),
    getApiBaseUrl: () => host, localMediaResourceKey, LocalMediaEntry, LocalMediaIndex, LocalMediaSummary,
    mediaEntryUses, mediaUseMatches, summarizeLocalMedia, recordDiagnosticMeasurements() {}, setTimeout: (fn: () => void, ms: number) => ms == 0 ? setTimeout(fn, 0) : 0 };
  const sign = vi.fn(async (url: string) => host + (url.includes("movie2") ? "/signed2" : "/signed"));
  function open() {
    const cache = loadUtsClass("utils/im/localMediaCache.uts",
      "({ flushVideoBlockIndex, resolveLocalMediaFile, invalidateLocalMediaFile, lookupLocalMediaFile, clearLocalMedia" +
        (platform === "APP-ANDROID" ? ", hasCompleteVideoBlocks" : "") + " })", state, platform);
    const RangeServer = loadUtsClass("utils/im/chatVideoRange.uts", "ChatVideoRangeServer", {
      ...state, ...cache, ...transport, fetchAuthProtectedFileAkUrl: sign,
    }, platform);
    return { cache, server: new RangeServer(() => true) };
  }
  const key = "/api/f/s3/movie.mp4", picture = "/api/f/s3/photo.jpg";
  const address = (session: ReturnType<typeof open>, cover = false) => session.server.address(key, key + "?ak=rotated", "conversation", cover);
  async function read(url: string, start: number, end: number, expected = video) {
    const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Range")).toBe(`bytes ${start}-${end}/${expected.length}`);
    expect(Buffer.from(await res.arrayBuffer()).equals(expected.subarray(start, end + 1))).toBe(true);
  }
  const secondKey = "/api/f/s3/movie2.mp4";
  let session = open();
  try {
    // Byte zero is a separate probe. This keyframe needs both 512 KiB blocks.
    const largeCover = await session.server.directCoverAddress(host + "/large");
    await read(largeCover, 430322, 684856, large);
    // Short final block: the MP4 index starts 646791 bytes from EOF.
    const indexStart = large.length - 646791;
    await read(largeCover, indexStart, indexStart + 127, large);
    const beyond = await fetch(largeCover, { headers: { Range: "bytes=1048577-1048578" } });
    await expect(beyond.arrayBuffer()).rejects.toThrow();
    session.server.releaseCover(largeCover);
    const external = await session.server.directCoverAddress(host + "/signed");
    await read(external, 0, 64);
    const fetched = requested.slice();
    const blocked = await fetch(external, { headers: { Range: "bytes=24500-24599" } });
    await expect(blocked.arrayBuffer()).rejects.toThrow();
    await read(external, 0, 64);
    expect(requested).toEqual(fetched);
    expect(sign).not.toHaveBeenCalled();
    session.server.releaseCover(external);
    requested.length = 0;
    fs.writeFileSync(join(dir, "picture"), "test-image");
    const cover = await address(session, true);
    expect(requested).toEqual([]);
    const second = await session.server.address(secondKey, secondKey, "conversation", false);
    const [image] = await Promise.all([
      session.cache.resolveLocalMediaFile(picture, "image", "conversation", async () => join(dir, "picture")),
      read(cover, 0, 100),
      read(second, 0, 6000, secondVideo),
    ]);
    expect(fs.readFileSync(/* @fixture */ image, "utf8")).toBe("test-image");
    const secondBeforeRestart = secondRequests;
    const initial = requested.slice();
    const middle = await fetch(cover, { headers: { Range: "bytes=24500-24599" } });
    await expect(middle.arrayBuffer()).rejects.toThrow();
    expect(requested).toEqual(initial);
    session.server.releaseCover(cover);
    await expect(fetch(cover)).rejects.toThrow();
    const play = await address(session);
    const invalid = await fetch(play, { headers: { Range: "bytes=48000-" } });
    expect(invalid.status).toBe(416);
    await Promise.all([read(play, 0, 6000), read(play, 3500, 6200)]);
    await read(play, 42100, 47999);
    if (platform === "APP-HARMONY") {
      expect(session.server.isHevcPlayback(play)).toBe(true);
      expect(session.server.isHevcPlayback(second)).toBe(false);
      expect(session.server.isHevcPlayback(cover)).toBe(false);
    }
    const first = requested.slice();
    expect(first.reduce((n, [s, e]) => n + e - s + 1, 0)).toBeLessThan(video.length);
    const ordered = first.slice().sort((a, b) => a[0] - b[0]);
    expect(ordered.every(([s], i) => i === 0 || s > ordered[i - 1][1])).toBe(true);
    session.server.close();
    session = open();
    const replay = await address(session);
    sign.mockClear();
    await read(await session.server.address(secondKey, secondKey, "conversation", false), 0, 6000, secondVideo);
    expect(secondRequests).toBe(secondBeforeRestart);
    await read(replay, 3500, 6200);
    await read(replay, 42100, 47999);
    expect(requested).toEqual(first);
    expect(sign).not.toHaveBeenCalled();
    expect(await session.cache.lookupLocalMediaFile(picture + "?ak=new", "image", "conversation")).toBe(image);
    expect(await session.cache.lookupLocalMediaFile(picture + "?sk=unknown", "image", "conversation")).toBe("");
    if (platform === "APP-ANDROID") expect(session.cache.hasCompleteVideoBlocks(key, video.length)).toBe(false);
    await read(replay, 0, video.length - 1);
    if (platform === "APP-ANDROID") expect(session.cache.hasCompleteVideoBlocks(key, video.length)).toBe(true);
    expect(requested.reduce((n, [s, e]) => n + e - s + 1, 0)).toBe(video.length);
    session.server.close();
    session = open();
    const offline = await address(session);
    sign.mockRejectedValueOnce(new Error("offline"));
    await read(offline, 0, video.length - 1);
    await read(await address(session, true), 24500, 24599);
    expect(await session.cache.clearLocalMedia("video", "conversation")).toBe(0);
    expect(await session.cache.lookupLocalMediaFile(picture, "image", "conversation")).toBe(image);
    account = "bob";
    await expect(fetch(offline)).rejects.toThrow();
    session.server.close();
    session = open();
    sign.mockReset().mockResolvedValue(host + "/signed");
    const before = requested.length;
    await read(await address(session), 0, 100);
    expect(requested.length).toBeGreaterThan(before);
    expect(await session.cache.lookupLocalMediaFile(picture, "image", "conversation")).toBe("");
  } finally {
    session.server.close();
    for (const socket of clients.values()) socket.destroy();
    for (const server of servers.values()) server.close();
    origin.closeAllConnections();
    origin.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("settles a stalled Harmony socket write once even if native success arrives after timeout", async () => {
  vi.useFakeTimers();
  try {
    const source = fs.readFileSync("uni_modules/nuwax-video-stream/utssdk/app-harmony/index.uts", "utf8")
      .replace(/^import .*$/gm, "").replace(/^@UTSJS.keepAlive$/gm, "").replace(/^export /gm, "");
    const { code } = transformSync(source, { loader: "ts" });
    const bridge = new Function(code + ";return {clients, writeVideoSocket};")();
    let complete!: () => void;
    const close = vi.fn(async () => {});
    const done = vi.fn();
    bridge.clients.set("client", { close, send: () => new Promise<void>(resolve => { complete = resolve; }) });
    bridge.writeVideoSocket("client", new ArrayBuffer(16), done);
    await vi.advanceTimersByTimeAsync(30000);
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    expect(bridge.clients.size).toBe(0);
    complete();
    await Promise.resolve();
    expect(close).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
