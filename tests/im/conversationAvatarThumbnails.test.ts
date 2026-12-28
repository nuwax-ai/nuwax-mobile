import { setImmediate as flushPromises } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { loadUtsClass, utsForPlatform } from "./runtimeHarness";

function deferred() {
  let finish!: (path: string) => void;
  const promise = new Promise<string>(resolve => { finish = resolve; });
  return { promise, finish };
}

it("limits source resolution and decoding together and shares pending requests", async () => {
  const downloads = [deferred(), deferred(), deferred()];
  const decodes = [deferred(), deferred(), deferred()];
  const source = downloads.map(d => vi.fn(() => d.promise));
  const prepare = vi.fn(() => decodes[prepare.mock.calls.length - 1].promise);
  const release = vi.fn();
  const Pool = loadUtsClass("utils/im/conversationAvatarThumbnails.uts", "ConversationAvatarThumbnails", {
    prepareChatImageThumbnail: prepare, releaseChatImageThumbnail: release,
  });
  const pool = new Pool();
  const a = pool.resolve("a", source[0], 192);
  expect(pool.resolve("a", source[0], 192)).toBe(a);
  const b = pool.resolve("b", source[1], 192);
  const c = pool.resolve("c", source[2], 192);
  await flushPromises();
  expect(source[1]).toHaveBeenCalledTimes(1);
  expect(source[2]).not.toHaveBeenCalled();
  downloads[0].finish("a-source");
  await flushPromises();
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(source[2]).not.toHaveBeenCalled();
  decodes[0].finish("a-thumb");
  expect(await a).toBe("a-thumb");
  await flushPromises();
  expect(source[2]).toHaveBeenCalledTimes(1);
  downloads[1].finish("b-source");
  await flushPromises();
  expect(prepare).toHaveBeenCalledTimes(2);
  pool.clear();
  expect(release).toHaveBeenCalledWith("a-thumb");
  decodes[1].finish("b-thumb");
  downloads[2].finish("c-source");
  expect(await b).toBe("");
  expect(await c).toBe("");
  expect(release).toHaveBeenCalledWith("b-thumb");
  expect(prepare).toHaveBeenCalledTimes(2);
});

it("settles queued work on clear and lets a new generation resolve the same key", async () => {
  const old = deferred();
  const prepare = vi.fn(async (path: string) => `${path}-thumb`);
  const Pool = loadUtsClass("utils/im/conversationAvatarThumbnails.uts", "ConversationAvatarThumbnails", {
    prepareChatImageThumbnail: prepare, releaseChatImageThumbnail: vi.fn(),
  });
  const pool = new Pool();
  const a = pool.resolve("a", () => old.promise, 192);
  const b = pool.resolve("b", () => old.promise, 192);
  const queuedSource = vi.fn(async () => "queued");
  const queued = pool.resolve("queued", queuedSource, 192);
  await Promise.resolve();
  pool.clear();
  expect(await queued).toBe("");
  expect(queuedSource).not.toHaveBeenCalled();
  const fresh = pool.resolve("a", async () => "fresh", 192);
  old.finish("old");
  expect(await a).toBe("");
  expect(await b).toBe("");
  expect(await fresh).toBe("fresh-thumb");
  expect(prepare).toHaveBeenCalledTimes(1);
});

it("keeps SVG resolution in the queue without treating its source as an owned thumbnail", async () => {
  const release = vi.fn();
  const prepare = vi.fn();
  const Pool = loadUtsClass("utils/im/conversationAvatarThumbnails.uts", "ConversationAvatarThumbnails", {
    prepareChatImageThumbnail: prepare, releaseChatImageThumbnail: release,
  });
  const pool = new Pool();
  expect(await pool.resolve("svg", async () => "shared.svg", 192, false)).toBe("shared.svg");
  pool.clear();
  expect(prepare).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
});

it("does not delete a shared source when thumbnail preparation returns it unchanged", async () => {
  const release = vi.fn();
  const Pool = loadUtsClass("utils/im/conversationAvatarThumbnails.uts", "ConversationAvatarThumbnails", {
    prepareChatImageThumbnail: vi.fn(async (path: string) => path), releaseChatImageThumbnail: release,
  });
  const pool = new Pool();
  expect(await pool.resolve("small", async () => "shared-file", 192)).toBe("shared-file");
  pool.clear();
  expect(release).not.toHaveBeenCalled();
});

it("queues Harmony source resolution while retaining other platforms' signing path", () => {
  const source = readFileSync("pages/message/message-content.uvue", "utf8");
  const harmony = utsForPlatform(source, "APP-HARMONY");
  const android = utsForPlatform(source, "APP-ANDROID");
  const section = harmony.slice(harmony.indexOf("async function resolveConvIconUrl"), harmony.indexOf("function resolveIconInto"));
  expect(section.indexOf("conversationAvatarThumbnails.resolve")).toBeLessThan(section.indexOf("resolveDisplayImageUrl("));
  expect(android).toContain("fetchAuthProtectedFileAkUrl(requestUrl)");
  expect(android).not.toContain("conversationAvatarThumbnails.resolve");
  expect(harmony).toContain("avatarGeneration != conversationAvatarGeneration");
});
